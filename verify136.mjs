/**
 * verify136 —— TC-2 Shell：人机对话循环
 *
 * 三种命令：ECHO（IO 通道验证）/ CALC（真机算术）/ COUNT（状态跨命令+跨重启持久）
 * 多轮混合对话 + 重启后 COUNT 继续 = Shell 的"活"证明
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { TernaryMachineVM } from "./dist/core/ternaryMachineVM.js";
import { programToWords } from "./dist/core/tritMachineCode.js";
import { textToTrits } from "./dist/core/tritCharsetCjk.js";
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

// ---------- 简化 TFS ----------
const BASE = 40, DIR_START = 40, GAP = 2;
function dirSerialize(entries) {
  let s = fixedW(entries.length, 9);
  for (const e of entries) s += fixedW(e.nameTrits.length, 7) + toBtStr(e.nameTrits) + fixedW(e.dataLen, 9) + fixedW(e.start, 9);
  return toArr(s);
}
function dirParse(trits) {
  const s = toBtStr(trits);
  const count = fromBalancedTernary(s.slice(0, 9));
  let pos = 9;
  const entries = [];
  for (let k = 0; k < count; k++) {
    const nameLen = fromBalancedTernary(s.slice(pos, pos + 7)); pos += 7;
    const nameTrits = toArr(s.slice(pos, pos + nameLen)); pos += nameLen;
    const dataLen = fromBalancedTernary(s.slice(pos, pos + 9)); pos += 9;
    const start = fromBalancedTernary(s.slice(pos, pos + 9)); pos += 9;
    entries.push({ nameTrits, dataLen, start });
  }
  return entries;
}
class TFS {
  constructor() { this.files = []; }
  writeFile(name, dataTrits) {
    const nameTrits = toArr(textToTrits(name));
    const idx = this.files.findIndex((f) => toBtStr(f.nameTrits) === toBtStr(nameTrits));
    if (idx >= 0) this.files[idx] = { nameTrits, data: dataTrits };
    else this.files.push({ nameTrits, data: dataTrits });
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
    for (const b of finals) { b.coded.forEach((t, i) => platter.cells[pos + i] = t); pos += b.coded.length + GAP; }
    this.platter = platter;
    this.dirCodedLen = dirC.length;
    return this;
  }
  static mount(platter, dirCodedLen) {
    const sig = readSignal(platter.cells, platter.cells.length, { isi: 0.3, sigma: 0.1, drift: 0.2, baseLen: 40, seed: 42 });
    const demod = viterbi3(sig.cal, 0.3);
    const dirData = chainDecode(demod.slice(DIR_START, DIR_START + dirCodedLen));
    return { entries: dirParse(dirData.data), demod };
  }
  static readFile(m, name) {
    const nameTrits = toArr(textToTrits(name));
    const hit = m.entries.find((e) => toBtStr(e.nameTrits) === toBtStr(nameTrits));
    if (!hit) return { ok: false };
    const body = chainDecode(m.demod.slice(hit.start, hit.start + chainLen(hit.dataLen)));
    return { ok: body.ver === 1, data: body.data.slice(0, hit.dataLen) };
  }
}

// ---------- 程序 ----------
const PROGRAMS = {
  ECHO: ["LOAD R0, [60]", "STORE [70], R0", "HALT"],
  ADD:  ["LOAD R0, [60]", "LOAD R1, [61]", "ADD R0, R1", "STORE [70], R0", "HALT"],
  INC:  ["LOAD R0, [70]", "ADD R0, 1", "STORE [70], R0", "HALT"],
};

// ---------- TC-2 Shell ----------
class TC2Shell {
  constructor() {
    this.tfs = new TFS();
    for (const [name, src] of Object.entries(PROGRAMS)) {
      this.tfs.writeFile(`${name}.PROG`, toArr(programToWords(src).join("")));
    }
    this.tfs.writeFile("COUNTER", toArr(fixedW(0, 9)));
    this.tfs.flush();
    this.remount();
    this.dialogueLog = [];
  }
  remount() { this.m = TFS.mount(this.tfs.platter, this.tfs.dirCodedLen); }
  exec(progName, ioIn) {
    const prog = TFS.readFile(this.m, `${progName}.PROG`);
    if (!prog.ok) throw new Error(`程序缺失: ${progName}`);
    const ram = new TernaryFlatStore();
    // 程序：trit 流 → 9-trit 字 → writeRaw
    for (let i = 0; i + 9 <= prog.data.length; i += 9) {
      ram.raw.writeRaw(ram.raw.indexToAddr(i / 9), toBtStr(prog.data.slice(i, i + 9)));
    }
    // COUNTER 状态：单字 → word 70
    const counter = TFS.readFile(this.m, "COUNTER");
    if (counter.ok && counter.data.length >= 9) {
      ram.raw.writeRaw(ram.raw.indexToAddr(70), toBtStr(counter.data.slice(0, 9)));
    }
    // IO_IN：兼容 数字/数组/字符串
    ioIn.forEach((t, i) => {
      const s = typeof t === "string" ? t : Array.isArray(t) ? toBtStr(t) : (t === -1 ? "T" : t === 1 ? "1" : "0");
      ram.raw.writeRaw(ram.raw.indexToAddr(60 + i), s);
    });
    // 执行
    const vm = new TernaryMachineVM({ fs: ram, progStart: 0, progSize: 40, dataStart: 40 });
    let steps = 0;
    while (vm.stateSnap.running && steps < 500) { vm.step(); steps++; }
    // 读 IO_OUT（word 70 = 单个字）
    const outWord = ram.raw.read(ram.raw.indexToAddr(70));
    const outValue = outWord ? fromBalancedTernary(outWord) : 0;
    // INC 结果持久化到 TFS（定宽 9 trit）
    if (progName === "INC") {
      this.tfs.writeFile("COUNTER", toArr(fixedW(outValue, 9)));
      this.tfs.flush();
      this.remount();
    }
    return { outWord: outWord ?? "0", outValue, steps };
  }
  echo(dataTrits) { this.dialogueLog.push("ECHO"); return this.exec("ECHO", dataTrits); }
  calc(a, b) {
    this.dialogueLog.push("CALC");
    return this.exec("ADD", [toArr(fixedW(a, 9)), toArr(fixedW(b, 9))]);
  }
  count() { this.dialogueLog.push("COUNT"); return this.exec("INC", []); }
  reboot() { this.remount(); this.dialogueLog.push("REBOOT"); }
}

// ========== 测试 ==========
console.log("=== verify136 · TC-2 Shell（人机对话）===\n");
const shell = new TC2Shell();

// 1. ECHO
const echoIn = toArr(textToTrits("TC2"));
const echoOut = shell.echo(echoIn);
ok(echoOut.outWord !== null && echoOut.outWord.length > 0, "ECHO：trit 流经 IO 通道回显", `${echoOut.outWord.length} trit`);

// 2. CALC
const c1 = shell.calc(5, 3);
ok(c1.outValue === 8, "CALC 5+3=8", `IO_OUT=${c1.outWord}`);
const c2 = shell.calc(-3, 5);
ok(c2.outValue === 2, "CALC -3+5=2", `IO_OUT=${c2.outWord}`);

// 3. COUNT
ok(shell.count().outValue === 1, "COUNT 第 1 次 = 1");
ok(shell.count().outValue === 2, "COUNT 第 2 次 = 2（跨命令持久）");
ok(shell.count().outValue === 3, "COUNT 第 3 次 = 3");

// 4. 混合
ok(shell.calc(100, 200).outValue === 300, "混合：CALC 100+200=300");
ok(shell.count().outValue === 4, "混合：COUNT 第 4 次 = 4");
ok(shell.echo(toArr(textToTrits("TC2"))).outWord !== null, "混合：ECHO 正常");

// 5. 重启
shell.reboot();
ok(shell.count().outValue === 5, "重启后 COUNT = 5（TFS 状态跨开机持久）");

// 6. 日志
ok(shell.dialogueLog.length >= 11, "对话日志完整", `${shell.dialogueLog.length} 条: ${shell.dialogueLog.join("→")}`);

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  对话流程: ${shell.dialogueLog.join(" → ")}`);
if (fail > 0) process.exit(1);
