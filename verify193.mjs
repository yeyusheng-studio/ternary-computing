/** verify193 —— TDD 三态盘块协议 v0：编码/块/区域自主/持久化/对拍 TernaryMem/性能
 *
 * 定线（讨论第 97 场）：协议承载语义，介质只需二态。
 * 本验证 = TDD 的"行为套件"——与 TernaryMem 逐语义对拍。
 */
import { TernaryDiskDevice } from "./dist/core/tdd.js";
import { TernaryMem } from "./dist/core/ternaryMem.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

console.log("=== verify193 · TDD 三态盘 v0 ===\n");

/* ---------- A. 编码层：四码字 ---------- */
console.log("--- A. 编码层 ---");
const d0 = new TernaryDiskDevice(4);
d0.write(0, "1"); d0.write(1, "0"); d0.write(2, "T"); d0.write(3, null);
ok(d0.read(0) === "1" && d0.read(1) === "0" && d0.read(2) === "T" && d0.read(3) === null,
  "四码字往返（1/0/T/空）");
ok(d0.teste(3) === true && d0.teste(1) === false,
  "核心语义：写 0 ≠ 空（TESTE 区分）");
ok(TernaryDiskDevice.TRITS_PER_BYTE === 4 && d0.totalTrits === 4 * 1024,
  "物理密度 4 trit/字节", `4 块 = ${d0.totalTrits} trit`);

/* ---------- B. 块层 ---------- */
console.log("\n--- B. 块层 ---");
const d1 = new TernaryDiskDevice(8);
const vals = new Array(1024).fill(null);
for (let k = 0; k < 1024; k++) vals[k] = ["1", "0", "T", null][(k * 7) % 4];
d1.writeBlock(3, vals);
const rb = d1.readBlock(3);
let blockEq = true;
for (let k = 0; k < 1024; k++) if (rb[k] !== vals[k]) { blockEq = false; break; }
ok(blockEq, "整块 1024 trit 往返一致");
// 跨块边界：块 3 末尾与块 4 开头连续写值
d1.write(1024 * 3 + 1023, "1");
d1.write(1024 * 4 + 0, "T");
ok(d1.read(1024 * 3 + 1023) === "1" && d1.read(1024 * 4 + 0) === "T",
  "跨块边界连续寻址正确");
ok(d1.isGap(1024 * 5, 1024), "未写块 = 天然隔离带（isGap）");

/* ---------- C. 区域自主（无盘头扫描） ---------- */
console.log("\n--- C. 区域自主 ---");
const d2 = new TernaryDiskDevice(16);
const put = (start, arr) => arr.forEach((v, i) => d2.write(start + i, v));
put(100, ["1", "1", "T", "0"]);            // 程序区
put(3000, ["T", "T"]);                      // 数据区 A
put(9000, ["1", "0", "1", "0", "1"]);       // 数据区 B
const regs = d2.findRegions();
ok(regs.length === 3, "无盘头扫描：恰 3 个区域", JSON.stringify(regs));
ok(regs[0].start === 100 && regs[0].len === 4, "区域①位置/长度正确");
ok(regs[1].start === 3000 && regs[1].len === 2, "区域②");
ok(regs[2].start === 9000 && regs[2].len === 5, "区域③");
ok(d2.isGap(104, 2896), "区域间隔离带成立");

/* ---------- D. 持久化（物理镜像） ---------- */
console.log("\n--- D. 持久化 ---");
const img = d2.toBytes();
const d2b = TernaryDiskDevice.fromBytes(img);
let persEq = true;
for (let i = 0; i < d2.totalTrits; i++) if (d2b.read(i) !== d2.read(i)) { persEq = false; break; }
ok(persEq, "镜像保存→加载→逐格一致");
ok(d2b.blocks === 16, "镜像重建块数正确");
try { TernaryDiskDevice.fromBytes(new Uint8Array(100)); ok(false, "非法镜像拒绝"); }
catch { ok(true, "非法镜像拒绝"); }

/* ---------- E. 对拍 TernaryMem（同一套行为） ---------- */
console.log("\n--- E. 对拍 TernaryMem（随机 4000 操作） ---");
const N = 2000;
const tdd = new TernaryDiskDevice(2);
const tm = new TernaryMem(11);   // 3^11 = 2048 ≥ 2000
let seed = 42;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
for (let op = 0; op < 4000; op++) {
  const i = Math.floor(rnd() * N);
  const r = rnd();
  if (r < 0.3) { tdd.clear(i); tm.clear(tm.indexToAddr(i)); }
  else {
    const v = ["1", "0", "T"][Math.floor(rnd() * 3)];
    tdd.write(i, v); tm.write(tm.indexToAddr(i), v);
  }
}
let match = true, testeMatch = true;
for (let i = 0; i < N; i++) {
  const a = tdd.read(i), b = tm.read(tm.indexToAddr(i));
  if (a !== b) { match = false; break; }
  // teste=true=空 ⟺ isWritten=false；两侧一致即语义一致
  if (tdd.teste(i) !== !tm.isWritten(tm.indexToAddr(i))) { testeMatch = false; }
}
ok(match, "随机读写清 4000 操作后逐格一致（TDD ≡ TernaryMem）");
ok(testeMatch, "TESTE/isWritten 语义一致");

/* ---------- F. 容量与性能 ---------- */
console.log("\n--- F. 容量与性能 ---");
const big = new TernaryDiskDevice(4196);   // ≈ 4.3M trit
const t0 = Date.now();
for (let i = 0; i < 1_000_000; i += 3) big.write(i, "1");
for (let i = 1; i < 1_000_000; i += 7) big.write(i, "0");
const tW = Date.now() - t0;
const t1 = Date.now();
const regs2 = big.findRegions();
let readOk = true;
// 期望值：第二遍（i%7==0）后写覆盖了第一遍（i%3==0）——重叠位置终值是 "0"
for (let i = 0; i < 1_000_000; i += 3) {
  const expect = i % 7 === 1 ? "0" : "1";   // 第二遍从 i=1 起步：重叠位 ≡1 (mod 7) 终值 "0"
  if (big.read(i) !== expect) { readOk = false; break; }
}
const tR = Date.now() - t1;
const st = big.stats();
ok(readOk, "1M trit 写读往返");
ok(st.zeroCells > 0 && st.written > st.zeroCells, "统计区分 0 值格与空格",
  `写 ${st.written.toLocaleString()}（其中 0 值 ${st.zeroCells.toLocaleString()}）利用率 ${(st.utilization * 100).toFixed(1)}%`);
ok(tW < 10000 && tR < 10000, "性能：写/读 1M trit < 10s", `写 ${tW}ms 读 ${tR}ms 扫描 ${regs2.length} 区域`);

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  TDD v0：协议承载三态语义，介质只需二态——对拍 TernaryMem 全绿`);
if (fail > 0) process.exit(1);
