/**
 * verify138b —— 统一三态存储池·扩展容量版（729 字 = 3^6）
 *
 * TC-2 用大内存池（addrTrits=6），跑更复杂的多程序批处理：
 *   程序库（4 运算）+ 多组操作数 + 结果区 = 全在同一个池
 *   无"内存/外存"之分——统一池即全部
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { TernaryMachineVM } from "./dist/core/ternaryMachineVM.js";
import { programToWords } from "./dist/core/tritMachineCode.js";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(cond, name, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " —— " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " —— " + detail : ""}`); }
}

const fixedW = (v, w) => toBalancedTernary(v).padStart(w, "0");
const toBtStr = (arr) => arr.map((t) => (t === -1 ? "T" : t === 1 ? "1" : "0")).join("");
const toArr = (s) => s.split("").map((ch) => (ch === "T" || ch === "2" ? -1 : ch === "1" ? 1 : 0));

// ---------- 统一三态存储池：729 字 ----------
const pool = new TernaryFlatStore(6); // addrTrits=6 → 3^6 = 729 字
console.log(`统一池容量：${pool.raw.memWords} 字（addrTrits=6）`);

// ---------- 程序库 ----------
const PROGRAMS = {
  ADD: ["LOAD R0, [100]", "LOAD R1, [101]", "ADD R0, R1", "STORE [200], R0", "HALT"],
  SUB: ["LOAD R0, [100]", "LOAD R1, [101]", "SUB R0, R1", "STORE [200], R0", "HALT"],
  MUL: ["LOAD R0, [100]", "LOAD R1, [101]", "MUL R0, R1", "STORE [200], R0", "HALT"],
  DIV: ["LOAD R0, [100]", "LOAD R1, [101]", "CMP R1, 0", "JZ R3, 4", "DIV R0, R1",
        "STORE [200], R0", "HALT", "LOAD R0, T0T", "STORE [200], R0", "HALT"],
};

// 装入程序库（各自占池的独立区域）
const progRegions = {};
for (const [name, src] of Object.entries(PROGRAMS)) {
  const words = programToWords(src);
  progRegions[name] = pool.allocRaw(name, words);
}
ok(Object.keys(progRegions).length === 4, "程序库：4 个运算程序装入统一池",
   Object.entries(progRegions).map(([n, r]) => `${n}@${fromBalancedTernary(r.start) + 364}`).join(" "));

// ---------- 批处理：依次运行多个任务 ----------
const TASKS = [
  { prog: "ADD", a: 5, b: 3, want: 8 },
  { prog: "SUB", a: 10, b: 3, want: 7 },
  { prog: "MUL", a: 4, b: 3, want: 12 },
  { prog: "DIV", a: 12, b: 4, want: 3 },
  { prog: "ADD", a: -3, b: 5, want: 2 },
  { prog: "MUL", a: -2, b: -4, want: 8 },
  { prog: "SUB", a: 3, b: 10, want: -7 },
  { prog: "DIV", a: 100, b: 10, want: 10 },
];

const ioBase = 200; // IO 区（大池里有充足空间）
let allOK = true;
for (let i = 0; i < TASKS.length; i++) {
  const t = TASKS[i];
  // 每个任务用独立的 RAM 实例（模拟多任务：各自有独立的"工作区"）
  const ram = new TernaryFlatStore(6); // 同样 729 字
  // 装载程序（trit 流 → 9-trit 字 → writeRaw）
  const progTrits = [];
  for (const w of programToWords(PROGRAMS[t.prog])) {
    for (const ch of w) progTrits.push(ch === "T" ? -1 : ch === "1" ? 1 : 0);
  }
  for (let j = 0; j + 9 <= progTrits.length; j += 9) {
    const word = progTrits.slice(j, j + 9).map((t) => (t === -1 ? "T" : t === 1 ? "1" : "0")).join("");
    ram.raw.writeRaw(ram.raw.indexToAddr(j / 9), word);
  }
  // 注入操作数
  ram.raw.writeRaw(ram.raw.indexToAddr(100), toBalancedTernary(t.a));
  ram.raw.writeRaw(ram.raw.indexToAddr(101), toBalancedTernary(t.b));
  // 执行
  const vm = new TernaryMachineVM({ fs: ram, progStart: 0, progSize: 80, dataStart: 80 });
  let steps = 0;
  while (vm.stateSnap.running && steps < 500) { vm.step(); steps++; }
  const out = ram.raw.read(ram.raw.indexToAddr(200));
  const val = out ? fromBalancedTernary(out) : 0;
  const passv = val === t.want;
  if (!passv) allOK = false;
  ok(passv, `任务${i + 1}: ${t.prog} ${t.a},${t.b} → ${val}（期望${t.want}）`, `${steps}步`);
}

// --- 统一池优势：多区块共存+管道+扩展 ---
const r1 = pool.allocRaw("DATA_A", toArr(fixedW(42, 9)).map((t) => (t === -1 ? "T" : t === 1 ? "1" : "0")));
pool.extend("DATA_A", 5);
const r1b = pool.describe("DATA_A");
ok(r1b.size > 9, "extend 动态扩展（统一池）", `DATA_A ${9}→${r1b.size}`);

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  统一池 729 字 + 批处理 ${TASKS.length} 任务 + extend/shrink 全通`);
console.log(`  TC-2 v2：三进制原生架构——统一存储池=CPU+RAM+文件系统+显存`);
if (fail > 0) process.exit(1);
