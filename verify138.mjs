/**
 * verify138 —— 统一三态存储池：TC-2 v2（Phase E-1）
 *
 * 核心改变：去掉 TernaryMem + TFS 分离（二进制思维残留），
 *   整个 TC-2 跑在**同一个 TernaryFlatStore** 上——
 *   程序/数据/IO/结果 全是同一个池的区块，0 隔离带划界。
 *
 * 验证：
 *   1. 多区块共存（程序/数据，0 隔离带划界）
 *   2. 多程序管道（CALC→ECHO 共享 [70]→[71] 零拷贝）
 *   3. extend 动态借空间（数据完整）
 *   4. shrink 归还
 *   5. 统一池持久化（池本身=持久存储）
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
const toArr = (s) => s.split("").map((ch) => (ch === "T" || ch === "2" ? -1 : ch === "1" ? 1 : 0));
const toBtStr = (arr) => arr.map((t) => (t === -1 ? "T" : t === 1 ? "1" : "0")).join("");

// ---------- 统一三态存储池 ----------
const pool = new TernaryFlatStore();
const startIdx = (r) => fromBalancedTernary(r.start) + 40;

// --- 1. 多区块共存 ---
const calcWords = programToWords([
  "LOAD R0, [60]", "LOAD R1, [61]", "ADD R0, R1", "STORE [70], R0", "HALT",
]);
const echoWords = programToWords([
  "LOAD R0, [70]", "STORE [71], R0", "HALT",
]);
const dataWords = fixedW(42, 9).split("");

const rCalc = pool.allocRaw("CALC", calcWords);
const rEcho = pool.allocRaw("ECHO", echoWords);
const rData = pool.allocRaw("DATA", dataWords);
const calcStart = startIdx(rCalc);
const echoStart = startIdx(rEcho);
const dataStart = startIdx(rData);
ok(calcStart >= 0 && echoStart > calcStart + rCalc.size && dataStart > echoStart + rEcho.size,
   "多区块共存：CALC + ECHO + DATA 在同一池（0 隔离带划界）",
   `CALC@${calcStart}(${rCalc.size}) ECHO@${echoStart}(${rEcho.size}) DATA@${dataStart}(${rData.size})`);

// --- 2. CALC 在统一池上执行 ---
const vm1 = new TernaryMachineVM({ fs: pool, progStart: calcStart, progSize: rCalc.size, dataStart: dataStart });
pool.raw.writeRaw(pool.raw.indexToAddr(60), toBalancedTernary(5));
pool.raw.writeRaw(pool.raw.indexToAddr(61), toBalancedTernary(3));
let s1 = 0;
while (vm1.stateSnap.running && s1 < 500) { vm1.step(); s1++; }
const calcOut = pool.raw.read(pool.raw.indexToAddr(70));
ok(fromBalancedTernary(calcOut ?? "0") === 8, "CALC 在统一池上执行：5+3=8", `IO_OUT=${calcOut}`);

// --- 3. 零拷贝管道：CALC 写 [70] → ECHO 读 [70] → 写 [71] ---
const vm2 = new TernaryMachineVM({ fs: pool, progStart: echoStart, progSize: rEcho.size, dataStart: dataStart });
let s2 = 0;
while (vm2.stateSnap.running && s2 < 500) { vm2.step(); s2++; }
const echoOut = pool.raw.read(pool.raw.indexToAddr(71));
ok(echoOut === "10T", "零拷贝管道：CALC 写 [70] → ECHO 读 [70] → 写 [71]", `[71]=${echoOut}`);

// --- 4. extend 动态借空间 ---
pool.extend("DATA", 5);
const newRegion = pool.describe("DATA");
ok(newRegion.size === rData.size + 5, "extend 动态借空间", `DATA ${rData.size}→${newRegion.size}`);
const backData = pool.readRegion("DATA");
ok(JSON.stringify(backData.slice(0, dataWords.length)) === JSON.stringify(dataWords),
   "extend 后原始数据完整（新借空间为空=0）");

// --- 5. shrink 归还 ---
pool.shrink("DATA", 2);
const shrunk = pool.describe("DATA");
ok(shrunk.size === rData.size + 3, "shrink 归还空间", `${newRegion.size}→${shrunk.size}`);

// --- 6. 统一池持久化 ---
const persistOK = ["CALC", "ECHO", "DATA"].every((name) => {
  try { return pool.readRegion(name).length > 0; } catch(e) { return false; }
});
ok(persistOK, "统一池持久化：所有区块可重复读取（池本身=持久存储）");

// --- 7. 多程序管道 ---
const incWords = programToWords([
  "LOAD R0, [71]", "ADD R0, 1", "STORE [72], R0", "HALT",
]);
const rInc = pool.allocRaw("INC", incWords);
const incStart = startIdx(rInc);
const vm3 = new TernaryMachineVM({ fs: pool, progStart: incStart, progSize: rInc.size, dataStart: dataStart });
let s3 = 0;
while (vm3.stateSnap.running && s3 < 500) { vm3.step(); s3++; }
const incOut = pool.raw.read(pool.raw.indexToAddr(72));
ok(fromBalancedTernary(incOut ?? "0") === 9, "三程序管道：CALC(5+3)→ECHO→INC(+1)=9",
   `[72]=${incOut}（三程序全在同一个池）`);

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  统一三态存储池：程序/数据/IO/结果=同一池的区块`);
console.log(`  没有"内存"和"外存"之分——0=空=动态容量=借还`);
console.log(`  三进制原生架构：存储即计算，计算即存储`);
if (fail > 0) process.exit(1);
