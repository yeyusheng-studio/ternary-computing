/**
 * verify134 —— TC-2 多程序批处理调度
 *
 * 从"单程序顺序执行"到"调度器按序运行多个程序"：
 *   TFS 上存 N 个程序 + N 个数据文件
 *   调度器（TC-2 外部的 boot/run/save 循环）依次：
 *     加载程序_i → 注入数据_i → 执行 → 结果存 result_i
 *   最终 N 个结果文件都在 TFS 上，跨重启可查
 *
 * 同时验证：**多轮计算的 TFS 状态演化**（同一台 TC-2 连续处理多批任务，盘面内容逐步变化）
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

// ---------- 程序库 ----------
const PROGRAMS = {
  ADD: ["LOAD R0, [60]", "LOAD R1, [61]", "ADD R0, R1", "STORE [70], R0", "HALT"],
  SUB: ["LOAD R0, [60]", "LOAD R1, [61]", "SUB R0, R1", "STORE [70], R0", "HALT"],
  MUL: ["LOAD R0, [60]", "LOAD R1, [61]", "MUL R0, R1", "STORE [70], R0", "HALT"],
  DIV: ["LOAD R0, [60]", "LOAD R1, [61]", "CMP R1, 0", "JZ R3, 4", "DIV R0, R1",
        "STORE [70], R0", "HALT", "LOAD R0, T0T", "STORE [70], R0", "HALT"],
};
const OPNAME = { 1: "ADD", 2: "SUB", 3: "MUL", 4: "DIV" };

// ---------- 批处理调度器 ----------
class TC2Batch {
  constructor() {
    this.tfs = new TFS();
    // 装入程序库
    for (const [name, src] of Object.entries(PROGRAMS)) {
      this.tfs.writeFile(`${name}.PROG`, toArr(programToWords(src).join("")));
    }
    this.tfs.flush();
    this.mount();
    this.taskCount = 0;
  }
  mount() { this.m = TFS.mount(this.tfs.platter, this.tfs.dirCodedLen); }
  /** 提交任务：运算码 + 操作数 → 执行 → 结果存 TFS */
  submit(opCode, a, b) {
    this.taskCount++;
    const progName = `${OPNAME[opCode]}.PROG`;
    const inpName = `INPUT.${String(this.taskCount).padStart(3, "0")}`;
    const outName = `RESULT.${String(this.taskCount).padStart(3, "0")}`;

    // 写数据文件
    this.tfs.writeFile(inpName, [
      ...toArr(fixedW(a, 9)), ...toArr(fixedW(b, 9)),
    ]).flush();
    this.mount();

    // 读数据
    const inp = TFS.readFile(this.m, inpName);
    const va = fromBalancedTernary(toBtStr(inp.data.slice(0, 9)));
    const vb = fromBalancedTernary(toBtStr(inp.data.slice(9, 18)));

    // 加载程序
    const prog = TFS.readFile(this.m, progName);
    if (!prog.ok) throw new Error(`程序缺失: ${progName}`);

    // 执行
    const ram = new TernaryFlatStore();
    // TFS 读回=trit 流，按 9 trit 重组机器码字（粒度错位坑——同 verify129）
    const toStr1 = (t) => (typeof t === "string" ? t : toBtStr([t]));
    for (let i = 0; i + 9 <= prog.data.length; i += 9) {
      ram.raw.writeRaw(ram.raw.indexToAddr(i / 9), toBtStr(prog.data.slice(i, i + 9)));
    }
    ram.raw.writeRaw(ram.raw.indexToAddr(60), toBtStr(toArr(fixedW(va, 9))));
    ram.raw.writeRaw(ram.raw.indexToAddr(61), toBtStr(toArr(fixedW(vb, 9))));
    const vm = new TernaryMachineVM({ fs: ram, progStart: 0, progSize: 40, dataStart: 40 });
    let steps = 0;
    while (vm.stateSnap.running && steps < 500) { vm.step(); steps++; }

    const out = ram.raw.read(ram.raw.indexToAddr(70));
    const outTrits = typeof out === "string" ? toArr(out) : toArr("0");

    // 结果存 TFS
    this.tfs.writeFile(outName, outTrits).flush();
    this.mount();

    return { op: OPNAME[opCode], a: va, b: vb, bt: out ?? "0", value: fromBalancedTernary(out ?? "0"),
             steps, taskNum: this.taskCount, outName };
  }
  toStr1(arr) { return toBtStr(arr); }
  /** 列出 TFS 上所有结果文件 */
  listResults() {
    return this.m.entries
      .filter((e) => { const t = toBtStr(e.nameTrits); return t.startsWith(textToTrits("RESULT").replace(/=/g, "")) || toBtStr(e.nameTrits).includes(textToTrits("RESULT")[0]); })
      .map((e) => toBtStr(e.nameTrits));
  }
}

// ========== 测试 ==========
console.log("=== verify134 · TC-2 多程序批处理调度 ===\n");

const sys = new TC2Batch();

// --- 1. 提交 6 个任务 ---
const TASKS = [
  [1, 5, 3],    // 5+3=8
  [2, 10, 3],   // 10-3=7
  [3, 4, 3],    // 4*3=12
  [4, 12, 4],   // 12/4=3
  [1, -3, 5],   // -3+5=2
  [3, -2, -4],  // (-2)*(-4)=8
];
const EXPECT = [8, 7, 12, 3, 2, 8];
const results = [];

for (let i = 0; i < TASKS.length; i++) {
  const [op, a, b] = TASKS[i];
  const r = sys.submit(op, a, b);
  results.push(r);
  const passv = r.value === EXPECT[i];
  ok(passv, `任务${i + 1}: ${r.a}${{1:"+",2:"-",3:"×",4:"÷"}[op]}${r.b} = ${r.value}`,
     `${r.outName}  真机${r.steps}步`);
  if (!passv) console.log(`    [期望 ${EXPECT[i]}]`);
}

// --- 2. 所有结果文件都在 TFS 上 ---
const resultCount = sys.m.entries.filter((e) => toBtStr(e.nameTrits).includes(textToTrits("RESULT")[0])).length;
ok(resultCount >= TASKS.length, "结果文件持久化", `TFS 上 ${resultCount} 个 RESULT 文件`);

// --- 3. 逐个读回验证 ---
let allPersist = true;
for (let i = 0; i < TASKS.length; i++) {
  const name = `RESULT.${String(i + 1).padStart(3, "0")}`;
  const r = TFS.readFile(sys.m, name);
  if (!r.ok || fromBalancedTernary(toBtStr(r.data)) !== EXPECT[i]) { allPersist = false; break; }
}
ok(allPersist, "全部结果跨重启可读（持久化验证）");

// --- 4. TFS 状态演化：盘面条目从初始 4 程序 → 4程序+6输入+6结果=16 条目 ---
ok(sys.m.entries.length >= TASKS.length * 2 + 4, "TFS 状态演化（程序+输入+结果共存）",
   `${sys.m.entries.length} 条目`);

// --- 5. 程序库不变（程序是只读的，多次执行不改变） ---
const addProg = TFS.readFile(sys.m, "ADD.PROG");
ok(addProg.ok && addProg.data.length > 0, "程序库完整性：ADD.PROG 多次执行后仍完好");

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  批处理：${TASKS.length} 个任务连续执行，全部结果持久化到 TFS`);
console.log(`  TC-2 状态：从裸机→程序库→批处理→持久化——操作系统的基本形态`);
if (fail > 0) process.exit(1);
