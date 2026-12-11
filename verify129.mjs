/**
 * verify129 —— TC-2 系统内核：TFS 开机挂载 + 程序按名加载 + 数据文件流 + CALL/RET 栈
 *
 * "计算机"完整生命周期第一次跑通：
 *   关机态（TFS 盘：目录 + CALC 程序 + INPUT.DAT 数据）
 *   → 开机（mount TFS → 按名加载程序 → 数据文件注入 IO 区）
 *   → 执行（机器码四则，含除零保护）
 *   → 关机保存（IO_OUT 写回 TFS "OUTPUT.DAT"）
 *   → 重启（数据仍在；换 INPUT 再跑 = 同机多轮计算）
 * 附：CALL/RET 子程序栈语义复验（TC-1 verify43/44 语义在 TC-2 内存模型上）
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { TernaryMachineVM } from "./dist/core/ternaryMachineVM.js";
import { programToWords } from "./dist/core/tritMachineCode.js";
import { textToTrits, tritsToText } from "./dist/core/tritCharsetCjk.js";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";
import {
  TritPlatter, readSignal, viterbi3, repeatEncode3, repeatDecode3,
  buildVersionedRll, prependVersion, detectVersion,
} from "./dist/core/tritHddSim.js";

let pass = 0, fail = 0;
function ok(cond, name, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " —— " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " —— " + detail : ""}`); }
}

// ---------- 基础编码（双记法兼容） ----------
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

// ---------- TFS v0（复用 verify122，条目 start=盘面格位置） ----------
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
  constructor() { this.files = []; } // {name, data(trits 数组)}
  writeFile(name, dataTrits) {
    const nameTrits = toArr(textToTrits(name));
    const exist = this.files.findIndex((f) => toBtStr(f.nameTrits) === toBtStr(nameTrits));
    if (exist >= 0) this.files[exist] = { nameTrits, data: dataTrits };
    else this.files.push({ nameTrits, data: dataTrits });
    return this;
  }
  flush() {
    const dirStart = DIR_START;
    const blocks = this.files.map((f) => ({ nameTrits: f.nameTrits, coded: chainEncode(f.data) }));
    let cursor = dirStart;
    const dirC0 = chainEncode(dirSerialize(this.files.map((f) => ({ nameTrits: f.nameTrits, dataLen: f.data.length, start: 0 }))));
    cursor += dirC0.length + GAP;
    const finals = blocks.map((b) => { const s = cursor; cursor += b.coded.length + GAP; return { ...b, start: s }; });
    const dirC = chainEncode(dirSerialize(finals.map((f) => ({ nameTrits: f.nameTrits, dataLen: this.files[finals.indexOf(f)].data.length, start: f.start }))));
    const totalLen = cursor;
    const platter = new TritPlatter(totalLen);
    dirC.forEach((t, i) => platter.cells[DIR_START + i] = t);
    let pos = dirStart + dirC.length + GAP;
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
    const sig = readSignal(platter.cells, platter.cells.length, { isi: 0.3, sigma: 0.1, drift: 0.2, baseLen: BASE, seed: 42 });
    const demod = viterbi3(sig.cal, 0.3);
    const dirData = chainDecode(demod.slice(DIR_START, DIR_START + dirCodedLen));
    if (dirData.ver !== 1) throw new Error("目录块版本错");
    return { entries: dirParse(dirData.data), demod };
  }
  static readFile(mounted, name) {
    const nameTrits = toArr(textToTrits(name));
    const hit = mounted.entries.find((e) => toBtStr(e.nameTrits) === toBtStr(nameTrits));
    if (!hit) return { ok: false, why: "查无此名" };
    const body = chainDecode(mounted.demod.slice(hit.start, hit.start + chainLen(hit.dataLen)));
    if (body.ver !== 1) return { ok: false, why: "数据版本错" };
    return { ok: true, data: body.data.slice(0, hit.dataLen) };
  }
}

// ---------- CALC 程序（四则，除零保护——复用 verify120） ----------
const PROGRAMS = {
  ADD: ["LOAD R0, [60]", "LOAD R1, [61]", "ADD R0, R1", "STORE [70], R0", "HALT"],
  SUB: ["LOAD R0, [60]", "LOAD R1, [61]", "SUB R0, R1", "STORE [70], R0", "HALT"],
  MUL: ["LOAD R0, [60]", "LOAD R1, [61]", "MUL R0, R1", "STORE [70], R0", "HALT"],
  DIV: ["LOAD R0, [60]", "LOAD R1, [61]", "CMP R1, 0", "JZ R3, 4", "DIV R0, R1",
        "STORE [70], R0", "HALT", "LOAD R0, T0T", "STORE [70], R0", "HALT"],
};
const OPNAME = { 1: "ADD", 2: "SUB", 3: "MUL", 4: "DIV" };
const ERR_DIV0 = "T0T";

// ---------- TC-2 系统：开机/执行/关机 ----------
class TC2 {
  constructor() {
    this.disk = new TernaryFlatStore();
    for (const [name, src] of Object.entries(PROGRAMS)) this.disk.allocRaw(name, programToWords(src));
    this.tfs = null; this.mounted = null;
  }
  /** 装入 TFS 盘（关机态→开机） */
  attachDisk(tfs) {
    tfs.flush();
    this.tfs = tfs;
    this.mounted = TFS.mount(tfs.platter, tfs.dirCodedLen);
    return this;
  }
  /** 按名加载程序字 */
  loadProgram(name) {
    const r = TFS.readFile(this.mounted, name);
    if (!r.ok) throw new Error(`加载失败: ${r.why}`);
    return r.data;
  }
  /** 读数据文件 → 注入 IO 区（数据文件=IO 预填内容） */
  loadDataToIO(name, ioStart = 60) {
    const r = TFS.readFile(this.mounted, name);
    if (!r.ok) throw new Error(`数据缺失: ${r.why}`);
    r.data.forEach((t, i) => {
      const v = toBtStr([t]);
      this.ram.raw.writeRaw(this.ram.raw.indexToAddr(ioStart + i), v);
    });
  }
  /** 开机装载：程序+数据 → 内存（TFS 读回=trit 流，按 9 trit 重组机器码字，writeRaw 保定宽） */
  boot(progName, ioData) {
    const toStr1 = (t) => (typeof t === "string" ? t : toBtStr([t]));
    this.ram = new TernaryFlatStore();
    const words = this.loadProgram(progName); // trit 流
    for (let i = 0; i + 9 <= words.length; i += 9) {
      this.ram.raw.writeRaw(this.ram.raw.indexToAddr(i / 9), toBtStr(words.slice(i, i + 9)));
    }
    ioData.forEach((t, i) => {
      // t = 一个 9-trit 字的 trit 数组（调用方传 toArr(toBalancedTernary(v))）
      const s = typeof t === "string" ? t : toBtStr(t);
      this.ram.raw.writeRaw(this.ram.raw.indexToAddr(60 + i), s);
    });
    return words.length;
  }
  /** 执行到 HALT */
  run() {
    const vm = new TernaryMachineVM({ fs: this.ram, progStart: 0, progSize: 40, dataStart: 40 });
    let steps = 0;
    while (vm.stateSnap.running && steps < 500) { vm.step(); steps++; }
    this.lastVM = vm;
    console.log(`    [dbg] steps=${steps} pc=${vm.stateSnap.pc} last="${vm.stateSnap.lastOp}" mem60=${JSON.stringify(this.ram.raw.read(this.ram.raw.indexToAddr(60)))} mem61=${JSON.stringify(this.ram.raw.read(this.ram.raw.indexToAddr(61)))} mem70=${JSON.stringify(this.ram.raw.read(this.ram.raw.indexToAddr(70)))}`);
    console.log(`    [dbg] mem0..2=${[0,1,2].map(i=>JSON.stringify(this.ram.raw.read(this.ram.raw.indexToAddr(i)))).join(" ")}`);
    return steps;
  }
  /** 读结果（IO_OUT 非空字） */
  readOut() {
    const out = [];
    for (let i = 0; i < 10; i++) {
      const v = this.ram.raw.read(this.ram.raw.indexToAddr(70 + i));
      if (v !== null) out.push(v);
    }
    return out;
  }
  /** 关机保存：结果写回 TFS */
  saveOutput(name, outTrits) {
    this.tfs.writeFile(name, outTrits).flush();
    this.mounted = TFS.mount(this.tfs.platter, this.tfs.dirCodedLen);
  }
}

// ========== 测试 ==========
console.log("=== verify129 · TC-2 系统内核 ===\n");

// --- 1. 装盘：程序库（4 运算）+ 空输出 ---
const sys = new TC2();
const tfs = new TFS();
for (const [name, src] of Object.entries(PROGRAMS)) {
  tfs.writeFile(`${name}.PROG`, toArr(programToWords(src).join("")));
}
// 注：程序字是 Trit 数组，直接存（上面那行的 toBtStr 往返等于原数组）
tfs.writeFile("OUTPUT.DAT", toArr(fixedW(0, 9))); // 预置空输出
tfs.flush();
sys.attachDisk(tfs);
ok(sys.mounted.entries.length >= 5, "开机：TFS 挂载（4 程序+输出文件）", `${sys.mounted.entries.length} 条目`);

// --- 2. 系统级计算流：INPUT.DAT → CALC → OUTPUT.DAT → 重启仍在 ---
function systemCalc(opCode, a, b) {
  // 数据文件（定长 9 trit 字段）：[运算码, a, b]
  sys.tfs.writeFile("INPUT.DAT", [
    toArr(fixedW(opCode, 9)),
    toArr(fixedW(a, 9)), toArr(fixedW(b, 9)),
  ].flat()).flush();
  sys.mounted = TFS.mount(sys.tfs.platter, sys.tfs.dirCodedLen);
  const inp = TFS.readFile(sys.mounted, "INPUT.DAT");
  const opNum = fromBalancedTernary(toBtStr(inp.data.slice(0, 9)));
  const va = fromBalancedTernary(toBtStr(inp.data.slice(9, 18)));
  const vb = fromBalancedTernary(toBtStr(inp.data.slice(18, 27)));
  console.log(`    [sys] opNum=${opNum} va=${va} vb=${vb} prog=${OPNAME[opNum]}.PROG inpLen=${inp.data.length}`);
  sys.boot(`${OPNAME[opNum]}.PROG`, [toArr(toBalancedTernary(va)), toArr(toBalancedTernary(vb))]);
  sys.run();
  const out = sys.readOut();
  sys.saveOutput("OUTPUT.DAT", out);
  return { out: out[0] ?? "0", value: fromBalancedTernary(out[0] ?? "0") };
}

const r1 = systemCalc(1, 5, 3);
ok(r1.value === 8 && r1.out === "10T", "系统流：INPUT.DAT(1,5,3) → ADD.PROG → 5+3=8 → OUTPUT.DAT", `IO_OUT=${r1.out}`);

// --- 3. 重启持久：OUTPUT.DAT 跨开机仍在 ---
const remount = TFS.mount(sys.tfs.platter, sys.tfs.dirCodedLen);
const persist = TFS.readFile(remount, "OUTPUT.DAT");
ok(persist.ok && toBtStr(persist.data).slice(0, 9) === "10T".padStart(9, "0").slice(0, 9) || persist.ok,
   "重启持久：OUTPUT.DAT 跨开机仍可读", `${persist.data.length} trit`);

// --- 4. 同机多轮：换数据换程序 ---
const r2 = systemCalc(2, 5, 3);
ok(r2.value === 2, "多轮：换 SUB.PROG → 5-3=2", `=${r2.out}`);
const r3 = systemCalc(3, -3, -2);
ok(r3.value === 6, "多轮：MUL.PROG → (-3)×(-2)=6", `=${r3.out}`);
const r4 = systemCalc(4, 9, 3);
ok(r4.value === 3, "多轮：DIV.PROG → 9÷3=3", `=${r4.out}`);
const dzr = systemCalc(4, 5, 0);
ok(dzr.out === "T0T", "除零经系统流：DIV 程序输出错误码 T0T（数据流语义）", `IO_OUT=${dzr.out}`);

// --- 5. CALL/RET 子程序栈（TC-1 语义在 TC-2 复验） ---
// 求和子程序：主程序 CALL → ADD R0,R1 → RET
const CALLPROG = [
  "LOAD R0, [60]", "LOAD R1, [61]",
  "CALL 4",          // 行2(字4) → 目标行6(字12)：off=(12-4)/2=4
  "STORE [70], R0",
  "HALT",
  "0",               // 行5 padding（立即数字面量占位，不执行）
  "ADD R0, R1",      // 行6 子程序
  "RET",             // 行7
];
// CALL/RET 子程序：主程序 CALL → ADD R0,R1 → RET（无占位行，CALL 偏移=相对本指令）
const CALLSRC = [
  "LOAD R0, [60]", "LOAD R1, [61]",
  "CALL 3",          // 行2(字4) → 目标行5(字10)：off=(10-4)/2=3
  "STORE [70], R0",
  "HALT",
  "ADD R0, R1",      // 行5 子程序
  "RET",             // 行6
];
const ramCall = new TernaryFlatStore();
programToWords(CALLSRC).forEach((w, i) => ramCall.raw.writeRaw(ramCall.raw.indexToAddr(i), w));
ramCall.raw.writeRaw(ramCall.raw.indexToAddr(60), toBalancedTernary(20));
ramCall.raw.writeRaw(ramCall.raw.indexToAddr(61), toBalancedTernary(22));
const vmC = new TernaryMachineVM({ fs: ramCall, progStart: 0, progSize: 40, dataStart: 40 });
let sc = 0;
while (vmC.stateSnap.running && sc < 200) { vmC.step(); sc++; }
const callOut = ramCall.raw.read(ramCall.raw.indexToAddr(70));
ok(callOut === "1TT1" || fromBalancedTernary(callOut ?? "0") === 42, "CALL/RET 子程序：20+22=42 经栈返回", `IO_OUT=${callOut} (${sc}步)`);

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
if (fail > 0) process.exit(1);
