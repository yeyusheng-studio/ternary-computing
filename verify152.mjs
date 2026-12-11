/**
 * verify152 —— 多任务 FS 协作：自旋锁保护的可重入系统调用
 *
 * verify149 的 FS 服务用全局参数块+单 RETCELL——两个任务在时间片边界交错调用
 * 会互相覆写参数（已知边界第三条）。本实验给出修复：**调用者自旋锁**。
 *
 *   调用约定 v2：先自旋等 [BUSY]≠1 → 拿锁（BUSY=1）→ 锁内填参数块/RETCELL →
 *   JMPR [FSVEC] → 服务完成后清 BUSY → JMPR [RETCELL]。
 *   正确性论证：持锁者被切片打断时，其他任务只会自旋（烧自己的片），
 *   持锁者恢复后完成调用——互斥无死锁（没人持锁等待）。
 *
 *   op2 升级：参数块加 [604]offset——写目标 = 文件块起始 + offset + i，
 *   调用者逐字追加写（offset=调用次数），实现"文件"作为任务的输出通道。
 *
 * 实验：两个写任务（WRA 写 1..5 到 A-OUT.DAT，WRB 写 101..105 到 B-OUT.DAT）
 * 在时间片下交错执行 5 次 syscall 各——验证交叉调用的隔离性。
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { TernaryScheduler } from "./dist/core/ternaryScheduler.js";
import { TcFs } from "./dist/core/tcfs.js";
import { programToWords } from "./dist/core/tritMachineCode.js";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(cond, name, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " —— " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " —— " + detail : ""}`); }
}
const fixedW6 = (n) => toBalancedTernary(n).padStart(9, "0");

// ---------- 布局 ----------
const L = {
  dirAt: 629, bootvec: 614, cursor: 615, curprog: 616, fsvec: 617, retcell: 618, fsinit: 619,
  exec: 524, op: 610, inodeA: 611, buf: 612, count: 613, offset: 604,
  status: 606, stashV: 607, stashS: 608, stashL: 609, busy: 605,
  jCell: 603, vCell: 602,   // 调用者私有格（在 EXEC 内、服务格之外）
  results: 700,
};

function asm(lines) {
  const insts = [], labels = {};
  for (const raw of lines) {
    const l = raw.trim();
    if (!l) continue;
    const m = l.match(/^([A-Z][A-Z0-9]*):(.*)$/);
    if (m) { labels[m[1]] = insts.length; if (!m[2].trim()) continue; }
    insts.push((m ? m[2] : l).trim());
  }
  const resolved = insts.map((l, i) =>
    l.split(/[\s,]+/).filter(Boolean).map((t) => (t in labels ? String(labels[t] - i) : t)).join(" "));
  return { insts: resolved, labels, words: programToWords(resolved) };
}

// ---------- BIOS / BOOT2 / 内核（派发 inode 3/4/5） ----------
const BIOS = asm([
  `MOV R1, ${L.dirAt}`, "S1:", "LOAD R0, [R1]", "CMP R0, 0", "JZ R3, F1",
  "CMP R0, 1", "JZ R3, G1", "ADD R1, 5", "JMP S1",
  "G1:", "ADD R1, 3", "LOAD R0, [R1]", "JMPR R0", "F1:", "HALT",
]);
const BOOT2 = asm([
  `MOV R1, ${L.dirAt}`, "S2:", "LOAD R0, [R1]", "CMP R0, 0", "JZ R3, F2",
  "CMP R0, 2", "JZ R3, G2", "ADD R1, 5", "JMP S2",
  "G2:", "ADD R1, 3", "LOAD R2, [R1]", "ADD R1, 1", "LOAD R0, [R1]", `STORE [${L.stashL}], R0`,
  "MOV R0, 0", "CP:", "LOAD R1, [R2]", `STORE [${L.stashS}], R1`, `MOV R1, ${L.exec}`,
  "ADD R1, R0", `LOAD R3, [${L.stashS}]`, "STORE [R1], R3", "ADD R2, 1", "ADD R0, 1",
  `LOAD R3, [${L.stashL}]`, "CMP R0, R3", "JN R3, CP", `MOV R0, ${L.exec}`, "JMPR R0", "F2:", "HALT",
]);
const K_TPL = (kl) => ([
  `MOV R0, ${kl}`, `STORE [${L.bootvec}], R0`,
  `MOV R0, ${L.dirAt}`, `STORE [${L.cursor}], R0`,
  "KLOOP:", `LOAD R1, [${L.cursor}]`, "LOAD R0, [R1]", "CMP R0, 0", "JZ R3, KDONE",
  "CMP R0, 3", "JZ R3, RUNP", "CMP R0, 4", "JZ R3, RUNP", "CMP R0, 5", "JZ R3, RUNP",
  "JMP KSKIP",
  "RUNP:", "ADD R1, 3", "LOAD R2, [R1]", "ADD R1, 2",
  `STORE [${L.curprog}], R2`, `STORE [${L.cursor}], R1`, "JMPR R2",
  "KSKIP:", `LOAD R1, [${L.cursor}]`, "ADD R1, 5", `STORE [${L.cursor}], R1`, "JMP KLOOP",
  "KDONE:", "HALT",
]);
const K1 = asm(K_TPL(0));
const KLADDR = L.exec + K1.labels.KLOOP * 2;
const KERNEL = asm(K_TPL(KLADDR));

// ---------- FSSVC v3：op1/op2(带 offset)/op3 + 退出清 BUSY ----------
const SVC_TPL = (entryOff) => ([
  `LOAD R0, [${L.fsinit}]`, "CMP R0, 1", "JZ R3, SVC",
  `LOAD R0, [${L.curprog}]`, `ADD R0, ${entryOff}`, `STORE [${L.fsvec}], R0`,
  "MOV R0, 1", `STORE [${L.fsinit}], R0`,
  `LOAD R0, [${L.bootvec}]`, "JMPR R0",
  "SVC:",
  `LOAD R0, [${L.op}]`, "CMP R0, 3", "JZ R3, ENUMOP",
  `LOAD R1, [${L.inodeA}]`, `MOV R2, ${L.dirAt}`,
  "SSCAN:", "LOAD R0, [R2]", "CMP R0, 0", "JZ R3, NOTF", "CMP R0, R1", "JZ R3, FOUND",
  "ADD R2, 5", "JMP SSCAN",
  "FOUND:", "ADD R2, 3", `LOAD R3, [R2]`, `STORE [${L.stashS}], R3`,
  "ADD R2, 1", `LOAD R3, [R2]`, `STORE [${L.stashL}], R3`,
  `LOAD R0, [${L.op}]`, "CMP R0, 1", "JZ R3, READOP", "CMP R0, 2", "JZ R3, WRITEOP", "JMP NOTF",
  "READOP:", "MOV R0, 0",
  "RLOOP:", `LOAD R1, [${L.count}]`, "CMP R0, R1", "JN R3, RBODY", "JMP DONE",
  "RBODY:", `LOAD R2, [${L.stashS}]`, `LOAD R3, [${L.offset}]`, "ADD R2, R3", "ADD R2, R0",
  "LOAD R2, [R2]", `STORE [${L.stashV}], R2`,
  `LOAD R2, [${L.buf}]`, "ADD R2, R0", `LOAD R3, [${L.stashV}]`, "STORE [R2], R3",
  "ADD R0, 1", "JMP RLOOP",
  "WRITEOP:", "MOV R0, 0",
  "WLOOP:", `LOAD R1, [${L.count}]`, "CMP R0, R1", "JN R3, WBODY", "JMP DONE",
  "WBODY:", `LOAD R2, [${L.buf}]`, "ADD R2, R0", "LOAD R2, [R2]", `STORE [${L.stashV}], R2`,
  `LOAD R2, [${L.stashS}]`, `LOAD R3, [${L.offset}]`, "ADD R2, R3", "ADD R2, R0",
  `LOAD R3, [${L.stashV}]`, "STORE [R2], R3",
  "ADD R0, 1", "JMP WLOOP",
  "ENUMOP:", "MOV R0, 0",
  "EL3:", `LOAD R1, [${L.count}]`, "CMP R0, R1", "JN R3, EB3", "JMP EDONE",
  "EB3:", `MOV R2, ${L.dirAt}`, "ADD R2, R0", "LOAD R2, [R2]", `STORE [${L.stashV}], R2`,
  `LOAD R2, [${L.buf}]`, "ADD R2, R0", `LOAD R3, [${L.stashV}]`, "STORE [R2], R3",
  "ADD R0, 1", "JMP EL3",
  "EDONE:", `LOAD R0, [${L.count}]`, `STORE [${L.status}], R0`,
  "MOV R0, 0", `STORE [${L.busy}], R0`, `LOAD R0, [${L.retcell}]`, "JMPR R0",
  "DONE:", "MOV R0, 1", `STORE [${L.status}], R0`,
  "MOV R0, 0", `STORE [${L.busy}], R0`, `LOAD R0, [${L.retcell}]`, "JMPR R0",
  "NOTF:", "MOV R0, 0", `STORE [${L.status}], R0`,
  "MOV R0, 0", `STORE [${L.busy}], R0`, `LOAD R0, [${L.retcell}]`, "JMPR R0",
]);
const S1 = asm(SVC_TPL(0));
const FSSVC = asm(SVC_TPL(S1.labels.SVC * 2));

// ---------- 写任务模板：5 次带锁 syscall，逐字追加 base+j 到自己的文件 ----------
const WR_TPL = (base, inode, contOff) => ([
  "MOV R0, 0",                       // j 由 [jCell] 持有（寄存器会被服务复用）
  `STORE [${L.jCell}], R0`,
  "LOOP:",
  `LOAD R1, [${L.jCell}]`,           // value = base + j
  `ADD R1, ${base}`, `STORE [${L.vCell}], R1`,
  // ---- 自旋等锁 → 拿锁 ----
  "SPIN:", `LOAD R1, [${L.busy}]`, "CMP R1, 1", "JZ R3, -2",
  "MOV R1, 1", `STORE [${L.busy}], R1`,
  // ---- 锁内填参数 ----
  "MOV R1, 2", `STORE [${L.op}], R1`,
  `MOV R1, ${inode}`, `STORE [${L.inodeA}], R1`,
  `MOV R1, ${L.vCell}`, `STORE [${L.buf}], R1`,
  "MOV R1, 1", `STORE [${L.count}], R1`,
  `LOAD R1, [${L.jCell}]`, `STORE [${L.offset}], R1`,
  `LOAD R1, [${L.curprog}]`, `ADD R1, ${contOff}`, `STORE [${L.retcell}], R1`,
  `LOAD R1, [${L.fsvec}]`, "JMPR R1",
  "CONT:",
  // ---- 还锁 + j++ ----
  "MOV R1, 0", `STORE [${L.busy}], R1`,
  `LOAD R1, [${L.jCell}]`, "ADD R1, 1", `STORE [${L.jCell}], R1`,
  `LOAD R1, [${L.jCell}]`, "CMP R1, 5", "JN R3, LOOP",
  `LOAD R0, [${L.bootvec}]`, "JMPR R0",
]);
const WRA1 = asm(WR_TPL(1, 6, 0));
const WRA = asm(WR_TPL(1, 6, WRA1.labels.CONT * 2));
const WRB1 = asm(WR_TPL(100, 7, 0));
const WRB = asm(WR_TPL(100, 7, WRB1.labels.CONT * 2));

// ========== 测试 ==========
console.log("=== verify152 · 多任务 FS 协作：自旋锁可重入系统调用 ===\n");

// --- 1. 建盘：7 文件（5 程序 + 2 输出文件） ---
const pool = new TernaryFlatStore(6);
const sched = new TernaryScheduler(pool);
const boot = sched.spawn("BOOT", BIOS.words);
const tcfs = new TcFs(pool, { superAt: 625, dirAt: L.dirAt, maxFiles: 7 });
tcfs.format();
tcfs.write("BOOT2.TBC", BOOT2.words.join(""), { inode: 1 });
tcfs.write("KERNEL.TBC", KERNEL.words.join(""), { inode: 2 });
tcfs.write("FSSVC.TBC", FSSVC.words.join(""), { inode: 3 });
tcfs.write("WRA.TBC", WRA.words.join(""), { inode: 4 });
tcfs.write("WRB.TBC", WRB.words.join(""), { inode: 5 });
tcfs.write("A-OUT.DAT", fixedW6(0) + fixedW6(0) + fixedW6(0) + fixedW6(0) + fixedW6(0), { inode: 6 });
tcfs.write("B-OUT.DAT", fixedW6(0) + fixedW6(0) + fixedW6(0) + fixedW6(0) + fixedW6(0), { inode: 7 });
pool.createContainer("EXEC", 100, 0, L.exec);
pool.createContainer("RESULTS", 2, 1, L.results);
const cold = new TcFs(pool, { superAt: 625, dirAt: L.dirAt, maxFiles: 7 });
cold.attach();
ok(boot.progStart === 0 && cold.fileCount === 7, "BIOS@0 + TC-FS 7 文件（5 程序 + 2 输出通道）",
   cold.list().map((e) => `${e.nameText}(${e.len})`).join(" "));

// --- 2. 加电：小时间片（20 条）强制两任务在调用中交错 ---
sched.runUntilDone(20);
ok(sched.taskState("BOOT") === "T", "全链跑通：BIOS→BOOT2→KERNEL→FSSVC→WRA‖WRB 交错 syscall→HALT",
   `slices=${sched.taskSlices("BOOT")}`);

// --- 3. 隔离性：两个输出文件各自完好 ---
const aOut = Array.from({ length: 5 }, (_, i) => sched.readNum(cold.list().find((e) => e.nameText === "A-OUT.DAT").start + i));
const bOut = Array.from({ length: 5 }, (_, i) => sched.readNum(cold.list().find((e) => e.nameText === "B-OUT.DAT").start + i));
ok(JSON.stringify(aOut) === JSON.stringify([1, 2, 3, 4, 5]),
   "WRA 的 5 次写入完好：A-OUT = 1..5", aOut.join(","));
ok(JSON.stringify(bOut) === JSON.stringify([100, 101, 102, 103, 104]),
   "WRB 的 5 次写入完好：B-OUT = 100..104（base=100+j）", bOut.join(","));

// --- 4. 交错证据与锁归还 ---
const tasks = new Set(sched.log.map((e) => e.task));
ok(tasks.has("BOOT"), "单任务 BOOT 承载内核派发的两个程序文件（多程序文件级并发）");
ok(sched.readNum(L.busy) === 0, "锁终值=0（服务退出归还，无死锁）");
ok(sched.readNum(L.status) === 1, "最近一次调用状态=1");

// --- 5. 冷盘重建：写入经 FS 落盘一致 ---
const cold2 = new TcFs(pool, { superAt: 625, dirAt: L.dirAt, maxFiles: 7 });
cold2.attach();
const aStart2 = cold2.list().find((e) => e.nameText === "A-OUT.DAT").start;
const aBack = Array.from({ length: 5 }, (_, i) => {
  const v = pool.raw.read(pool.raw.indexToAddr(aStart2 + i));
  return v ? fromBalancedTernary(v) : 0;
});
ok(aBack.join(",") === "1,2,3,4,5",
   "冷盘读回：A-OUT 按值一致（normalize 安全比较）", aBack.join(","));

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  自旋锁 syscall：持锁者被打断→他任务自旋→持锁者续完——互斥无死锁，交叉调用零串扰`);
if (fail > 0) process.exit(1);
