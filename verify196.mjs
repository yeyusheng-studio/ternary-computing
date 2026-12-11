/** verify196 —— TDD v1：9-trit 定宽字层 + 块校验和 + 机械盘扇区映射
 *
 * v0 的单 trit 语义已对拍 TernaryMem 全绿（verify193）。v1 补三层：
 *   字层：9-trit 定宽字读写（"0值字"≠"空字"——字层的 0值≠空格）
 *   完整性：块/盘校验和（按需检查，不占盘面——盘面平等不变）
 *   映射：4KB 扇区 = 16 块 + 扇区对齐镜像（dd 到真盘用）
 */
import { TernaryDiskDevice } from "./dist/core/tdd.js";
import { toBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

console.log("=== verify196 · TDD v1 ===\n");

/* ---------- A. 定宽字层 ---------- */
console.log("--- A. 9-trit 定宽字 ---");
const d = new TernaryDiskDevice(4);
const w0 = toBalancedTernary(9000).padStart(9, "0");     // 9000 ≤ 9841 → 9 trit 恰好
ok(w0.length === 9, "16000 的 9-trit 表示", w0);
d.writeWord(0, w0);
ok(d.readWord(0) === w0, "定宽字往返", w0);
d.writeWord(1, "000000001");                               // 值 1（前导 0）
ok(d.readWord(1) === "000000001", "前导 0 保留（值 1）");
ok(d.testeWord(1) === false, "0 开头字 ≠ 空字（testeWord=false）");
d.writeWord(2, "000000000");                               // 全零字（值 0）
ok(d.testeWord(2) === false, "全零字（值 0）≠ 空字");
ok(d.testeWord(3) === true, "未写字 = 空字");
d.clearWord(1);
ok(d.readWord(1) === null && d.testeWord(1) === true, "clearWord 归空");
try { d.writeWord(4, "1T0"); ok(false, "非法字拒绝"); }
catch { ok(true, "非法字（非 9 trit）拒绝"); }

/* ---------- B. 字容量与格一致性 ---------- */
console.log("\n--- B. 字/格一致性 ---");
ok(d.totalWords === Math.floor(d.totalTrits / 9), "字容量 = trit/9", `${d.totalWords} 字`);
// 字 0 与格 0..8 是同一物理区
d.writeWord(10, "1T0T0T1T0");
ok(d.read(90) === "1" && d.read(91) === "T" && d.read(98) === "0",
  "字层与格层共享物理（字10 = 格90..98）");

/* ---------- C. 块校验和 ---------- */
console.log("\n--- C. 校验和 ---");
const c0 = d.blockChecksum(0);
const c0again = d.blockChecksum(0);
ok(c0 === c0again, "块校验和确定性");
d.write(5, d.read(5) === "1" ? "T" : "1");
ok(d.blockChecksum(0) !== c0, "内容变化 → 校验和变化");
const dsk0 = d.diskChecksum();
d.write(3000, "T");
ok(d.diskChecksum() !== dsk0, "盘校验和随内容变化");

/* ---------- D. 扇区映射 ---------- */
console.log("\n--- D. 机械盘扇区映射 ---");
ok(TernaryDiskDevice.BLOCKS_PER_SECTOR === 16, "4KB 扇区 = 16 块（4096/256）");
const sd = new TernaryDiskDevice(64);   // 64 块 = 4 扇区
ok(sd.sectorOfBlock(0) === 0 && sd.sectorOfBlock(15) === 0 && sd.sectorOfBlock(16) === 1,
  "块→扇区映射正确");
ok(sd.sectorOfBlock(63) === 3, "块 63 → 扇区 3");
const img = d.toSectorImage();
ok(img.length % 4096 === 0, "扇区对齐镜像长度", `${img.length} 字节 = ${img.length / 4096} 扇区`);
const d2 = TernaryDiskDevice.fromBytes(img.subarray(0, d.totalTrits / 4));
let eq = true;
for (let i = 0; i < d.totalTrits; i++) if (d2.read(i) !== d.read(i)) { eq = false; break; }
ok(eq, "扇区对齐镜像往返无损");

/* ---------- E. 大规模字层性能 ---------- */
console.log("\n--- E. 字层性能 ---");
const big = new TernaryDiskDevice(4196);   // ≈4.3M trit ≈ 478K 字
const t0 = Date.now();
for (let wI = 0; wI < 100000; wI++) big.writeWord(wI, toBalancedTernary((wI % 9842) - 4921).padStart(9, "0"));
const tW = Date.now() - t0;
let bad = 0;
const t1 = Date.now();
for (let wI = 0; wI < 100000; wI++) if (big.readWord(wI) !== toBalancedTernary((wI % 9842) - 4921).padStart(9, "0")) bad++;
const tR = Date.now() - t1;
ok(bad === 0, "10 万字往返无损");
ok(tW < 10000 && tR < 10000, "字层性能", `写 ${tW}ms 读 ${tR}ms`);

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  TDD v1：定宽字 + 校验和 + 扇区映射——机械盘与 FPGA SDRAM 的三态盘协议就绪`);
if (fail > 0) process.exit(1);
